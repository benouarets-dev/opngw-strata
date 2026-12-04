---
title: Upserts and batches in Go
description: Upsert with typed conflict targets and atomic batches on the SQLite binding and database/sql.
updated: 2026-12-04
audience: developers
tags: [strata, go, upsert, batch, on-conflict]
---

## Upserts

`Upsert(ctx, insert, conflict)` is `INSERT … ON CONFLICT (target) DO UPDATE / DO NOTHING …
RETURNING` on SQLite and PostgreSQL. The target is one of the generated conflict targets of the
table, `<Table>On<Columns>`: its primary key and every unique column, constraint and index
(partial indexes excepted). A target of another table does not compile.

```go
// Write the insert's values of these columns into the existing row (excluded.<column>).
tag, err := q.Tags.Upsert(ctx, db.TagInsert{Name: "red", Uses: strata.Some[int32](1)},
    db.TagsOnOrgIDName.DoUpdate(db.Tags.Uses))

// Every column the insert sets, except the target's.
tag, err = q.Tags.Upsert(ctx, v, db.TagsOnOrgIDName.DoUpdate())

// Explicit values, and only when a condition on the existing row holds.
tag, err = q.Tags.Upsert(ctx, v,
    db.TagsOnID.DoUpdateSet(db.TagUpdate{Name: strata.Some("renamed")}).Where(db.Tags.Locked.Eq(false)))

// Insert if absent.
tag, err = q.Tags.Upsert(ctx, v, db.TagsOnOrgIDName.DoNothing())
if errors.Is(err, strata.ErrConflict) {
    // the row existed and was kept
}
```

`Upsert` returns the row as stored. When the existing row is kept (`DoNothing`, or a `Where`
that does not hold) it returns `strata.ErrConflict`. Inside `WithTenant` the tenant column is
filled in and only a row of the tenant is updated: on SQLite a conflict with another tenant's
row keeps it (`ErrConflict`), on PostgreSQL row-level security fails the statement. The
TypeScript side is `onConflictDoUpdate` / `onConflictDoNothing`
([Inserts, upserts, updates and deletes](../queries/writes.md)).

## Batches

`q.Batch()` queues statements and `Run` executes them atomically: on the SQLite binding as one
request of the bindings RPC (`{"batch": […]}`, one transaction on the database node, like D1's
batch), on `database/sql` in a transaction (a savepoint inside one, e.g. inside `WithTenant` on
PostgreSQL). Each queued statement returns a `*strata.Pending[T]`; read it after `Run`.

```go
b := q.Batch()
ada := b.Customers.Insert(db.CustomerInsert{Name: "Ada", Ref: "r-ada"})
tag := b.Tags.Upsert(db.TagInsert{Name: "red"}, db.TagsOnOrgIDName.DoUpdate())
gone := b.Customers.DeleteWhere(db.Customers.Active.Eq(false))
total := b.Customers.Count()
if err := b.Run(ctx); err != nil {
    return err // nothing was applied
}
c, err := ada.Get()
n, err := total.Get()
```

- Queued methods: `Get`, `First`, `List`, `Count`, `Insert`, `Upsert`, `Update`, `UpdateWhere`,
  `Delete`, `DeleteWhere`. `With` is not available in a batch (loading relations needs more
  queries).
- All or nothing for database errors: a failing statement rolls back every statement and `Run`
  returns its error (so does every `Pending`). A statement whose result is "no row"
  (`ErrNotFound`, `ErrConflict`) is not a failure: its `Pending` reports it.
- A batch runs once; a table of another database or tenant scope fails `Run` with
  `strata.ErrInvalid`.
- TypeScript: `db.batch([...])` ([Batches and transactions](../queries/batches.md)).
