---
title: Queries in Go
description: Read and write rows with the generated Go code — keys, conditions, ordering, cursor pagination, tenancy and transactions.
updated: 2026-12-04
audience: developers
tags: [strata, go, queries, pagination, tenancy]
---

```go
c, err := q.Customers.Insert(ctx, db.CustomerInsert{Name: "Ada", Ref: ref})
c, err = q.Customers.Get(ctx, c.ID) // strata.ErrNotFound when missing
rows, err := q.Customers.List(ctx,
    strata.Where(db.Customers.Tier.Eq(db.CustomerTierPro), db.Customers.DeletedAt.IsNull()),
    strata.OrderBy(db.Customers.CreatedAt.Desc()), strata.Limit(20))
n, err := q.Customers.Count(ctx, strata.Where(db.Customers.Active.Eq(true)))
page, err := q.Customers.Page(ctx, cursor, 20, strata.OrderBy(db.Customers.CreatedAt.Desc()))
c, err = q.Customers.Update(ctx, c.ID, db.CustomerUpdate{Name: strata.Some("Grace"), DeletedAt: strata.Null[time.Time]()})
n, err = q.Customers.UpdateWhere(ctx, db.CustomerUpdate{Active: strata.Some(false)}, db.Customers.Tier.Eq(db.CustomerTierFree))
err = q.Customers.Delete(ctx, c.ID)
n, err = q.Customers.DeleteWhere(ctx, db.Customers.DeletedAt.IsNotNull())
```

## Inserts and updates

`<Row>Insert` has plain fields for NOT NULL columns without a default and `strata.Opt[T]` for the
others (identity, database defaults, [portable generators](../schema/defaults.md), nullable,
tenant column); unset, the column is left out of the `INSERT`. A generator's value is made by the
runtime, as in TypeScript. `strata.Opt[*T]` set to nil writes NULL. A not-null column whose only
default is a `$defaultFn` is required (the type's comment lists those).

`<Row>Update` has `strata.Opt[T]` for every column: `strata.Some(v)` writes, `strata.Null[T]()`
writes NULL. `UpdateWhere` and `DeleteWhere` need a condition; `strata.All()` makes "every row"
explicit.

## Keys, conditions and ordering

- `Get`, `Update`, `Delete` take the key: the column's type, or `<Row>Key` for composite keys.
  Tables without a primary key get `strata.NoKey` and `strata.ErrNoPrimaryKey`.
- Typed columns: `Eq`, `Ne`, `Lt`, `Le`, `Gt`, `Ge`, `In`, `NotIn`, `Like`, `IsNull`,
  `IsNotNull`, `EqCol` (column = column, for joins), `Asc`, `Desc`; combine with `strata.And`,
  `Or`, `Not`. A column of another table fails with `strata.ErrInvalid`.
- `Get`, `First`, `List` and `Page` also take `With` options that load relations
  ([Relations and joins in Go](relations.md)).

## Cursor pagination

`Page(ctx, cursor, limit, opts…)` is keyset pagination: the `OrderBy` terms plus the primary key
as tiebreaker, `(a, b, id) > (…)` expanded per direction. The cursor is opaque (base64 of the
ordering and the last row's values) and fails with `strata.ErrInvalid` on another ordering.
Ordering columns must be NOT NULL scalars.

## Tenancy

As `db.withTenant` in TypeScript ([Tenancy](../schema/tenancy.md)): `q.WithTenant(ctx, id, fn)`
scopes tables with `tenant(t.orgId)`. Reads, counts, updates and deletes get `org_id = id`;
joined tables and relations loaded with `With` (target and join table) are scoped too; inserts
fill an unset tenant column; upserts update only the tenant's rows; a write that names another
tenant fails with `strata.ErrTenant`, and so does an insert outside `WithTenant` that leaves the
tenant column unset. On PostgreSQL `fn` runs in a transaction that calls
`set_config(<setting>, id, true)` for every tenant setting of the schema, so the
`<table>_tenant_isolation` policy applies to the same rows.

```go
err = q.WithTenant(ctx, orgID, func(q *db.Queries) error {
    projects, err := q.Projects.List(ctx, db.ProjectsRel.Tags.With())
    …
})
```

## Transactions

`q.Transaction(ctx, fn)` on `database/sql`; nested ones are savepoints. The SQLite binding runs
every call as one transaction and has no interactive ones: `Transaction` fails with
`strata.ErrUnsupported` there. Use a [batch](writes.md#batches) for atomic writes.

## Errors

`strata.ErrNotFound`, `ErrConflict` (an upsert kept the existing row), `ErrTenant`,
`ErrNoPrimaryKey`, `ErrUnsupported`, `ErrInvalid`; test with `errors.Is`.
