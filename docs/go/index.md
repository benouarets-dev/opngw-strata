---
title: Go code generation
description: strata generate go turns the TypeScript schema into typed Go code that runs on the Strata runtime of the opngw Go SDK.
updated: 2026-12-04
audience: developers
tags: [strata, go, codegen, sqlite, postgres]
---

Go services share the Strata schema with the TypeScript side: `strata generate go` turns it into
typed Go code that runs on a small runtime in the opngw Go SDK
(`github.com/benouarets-dev/opngw-sdk/strata`). Both sides read and write the same tables,
created by the same [migrations](../migrations/index.md).

```sh
strata generate go --out ./db --package db   # writes db/strata_gen.go
strata generate go --check                   # exit 1 when the file is not up to date (CI)
```

```go
import (
    opngw "github.com/benouarets-dev/opngw-sdk"
    "github.com/benouarets-dev/opngw-sdk/strata"

    "example.com/app/db"
)

env, _ := opngw.FromEnv()
cache, _ := env.SQLite("cache")
q := db.New(strata.NewSQLite(cache)) // SQLite binding, D1-like

// PostgreSQL: any database/sql handle, e.g. through the SDK's binding and pgx's stdlib driver.
pg, _ := env.Postgres("db")
sqlDB, _ := pg.Open(ctx, "pgx", opngw.RoleApp)
q = db.New(strata.NewSQL(sqlDB, strata.Postgres))
```

## What is generated

For each table:

- a row struct (`Customer`), an insert type (`CustomerInsert`, `strata.Opt` for optional
  fields), an update type (`CustomerUpdate`) and, for composite keys, a key type;
- typed columns (`db.Customers.Name`) for conditions, ordering, joins and selection, and string
  constants of the SQL names;
- conflict targets for upserts (`db.CustomersOnEmail`, one per primary key, unique column,
  unique constraint and unique index);
- for tables with relations: `<Row>With` (the loaded relations, the row's `With` field) and
  `<Table>Rel` (`strata.Many` / `strata.One` per relation).

And for the schema: `Queries` (one `strata.Table` per table, `WithTenant`, `Transaction`,
`Batch`) and the `Batch` type.

| Page                                      | Covers                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| [Queries in Go](queries.md)               | Get, First, List, Count, Page, Insert, Update, Delete, conditions, tenancy, transactions |
| [Relations and joins in Go](relations.md) | `With` (eager loading), `strata.Select` with joins and column selection                  |
| [Upserts and batches in Go](writes.md)    | `Upsert` with typed conflict targets, `Batch`                                            |
| [Types and JSON columns](types.md)        | Type mapping, nullability, user types for JSON columns, generators                       |
| [Design and tests](design.md)             | Decisions behind the generator and the runtime, determinism, how it is tested            |

## Configuration

The command reads the same `strata.config.ts` as migrations. Options come from the flags or from
a `go` section:

```ts
export default defineConfig({
  dialect: "postgres",
  schema: "./src/db/schema.ts",
  go: { out: "../api/db", package: "db", names: { people: "Person" } },
})
```

- `--out` (default `go.out`, else `./db` next to the config) and `--package` (default
  `go.package`, else the folder's name). The file is always `strata_gen.go`.
- `names` maps SQL table names to Go row names where the derived singular is wrong, or where a
  name clashes (a table `batches` would be `Batch`, which is the generated batch type).
- `generateGo(schema, options)` is exported from `@opngw/strata/migrate` for build tools.
