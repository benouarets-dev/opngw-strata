---
title: Tenancy
description: Scope every query to one tenant with tenant() and withTenant, backed by row-level security on PostgreSQL.
updated: 2026-12-04
audience: developers
tags: [strata, tenancy, rls, postgres, security]
---

`tenant(t.orgId)` declares a table's tenant column. `db.withTenant(id, fn)` scopes every query
on such tables inside `fn`:

- reads, joins and relational queries are filtered by the tenant (joined tables in their `ON`
  condition, many-to-many relations on the join table and on the target);
- inserts get the column filled in, and writes that name another tenant throw;
- upserts update only a row of the tenant: on SQLite a conflict with another tenant's row
  leaves it alone (nothing is returned), on PostgreSQL row-level security raises an error.

```ts
export const notes = table(
  "notes",
  { id: integer().primaryKey().identity(), orgId: integer().notNull(), body: text().notNull() },
  (t) => [tenant(t.orgId)],
)

await db.withTenant(orgId, async (t) => {
  const mine = await t.select().from(notes)
})
```

## Row-level security on PostgreSQL

Migrations add the policy `<table>_tenant_isolation`
(`org_id = NULLIF(current_setting('app.tenant_id', true), '')::<type>`) and force row-level
security, so the table owner is bound to it too. On PostgreSQL `withTenant` runs `fn` in a
transaction with `set_config('app.tenant_id', id, true)`, so raw SQL inside it is isolated as
well. Outside `withTenant` an application role sees no rows of tenant tables; superusers and
roles with `BYPASSRLS` skip policies (use them for admin work only). `tenant(column, { setting })`
changes the setting's name.

The insert type still lists the tenant column as required; pass it, or leave it out with a cast
until a tenant-aware insert type lands. Go's `WithTenant` works the same way
([Queries in Go](../go/queries.md#tenancy)).
