---
title: Tenancy
description: Scope every query to one tenant with tenant() and withTenant, backed by row-level security on PostgreSQL.
updated: 2026-12-05
audience: developers
tags: [strata, tenancy, rls, postgres, security, go]
---

`tenant(t.orgId)` declares a table's tenant column. `db.withTenant(id, fn)` in TypeScript and
`q.WithTenant(ctx, id, fn)` in Go scope every query on such tables inside `fn`:

- reads, counts, joins and relational queries are filtered by the tenant (joined tables in
  their `ON` condition, many-to-many relations on the join table and on the target);
- inserts get the column filled in, and writes that name another tenant fail (an error in
  TypeScript, `strata.ErrTenant` in Go); so does a Go insert outside `WithTenant` that leaves the
  tenant column unset;
- updates and deletes change only rows of the tenant;
- upserts update only a row of the tenant: on SQLite a conflict with another tenant's row
  leaves it alone (nothing is returned in TypeScript, `strata.ErrConflict` in Go), on
  PostgreSQL row-level security raises an error.

```ts title="src/db/schema.ts"
export const notes = table(
  "notes",
  { id: integer().primaryKey().identity(), orgId: integer().notNull(), body: text().notNull() },
  (t) => [tenant(t.orgId)],
)
```

```ts example
await db.withTenant(orgId, async (t) => {
  const mine = await t.select().from(notes)
  await t.insert(notes).values({ body: "hello" } as InferInsert<typeof notes>) // orgId filled in
})
```

```go example
err := q.WithTenant(ctx, orgID, func(q *db.Queries) error {
    mine, err := q.Notes.List(ctx)
    if err != nil {
        return err
    }
    _, err = q.Notes.Insert(ctx, db.NoteInsert{Body: "hello"}) // OrgID filled in
    return err
})
```

## Row-level security on PostgreSQL

Migrations add the policy `<table>_tenant_isolation`
(`org_id = NULLIF(current_setting('app.tenant_id', true), '')::<type>`) and force row-level
security, so the table owner is bound to it too. On PostgreSQL `withTenant` runs `fn` in a
transaction with `set_config('app.tenant_id', id, true)` (Go sets every tenant setting of the
schema), so raw SQL inside it is isolated as well. Outside `withTenant` an application role sees no rows of tenant tables; superusers and
roles with `BYPASSRLS` skip policies (use them for admin work only). `tenant(column, { setting })`
changes the setting's name.

In TypeScript the insert type still lists the tenant column as required; pass it, or leave it
out with a cast until a tenant-aware insert type lands. In Go the tenant field of the insert type
is a `strata.Opt`, filled in inside `WithTenant`.
