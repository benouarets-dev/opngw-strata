---
title: Go code generation
description: strata generate go turns the TypeScript schema into typed Go code that runs on the Strata runtime of the opngw Go SDK — the CLI, its configuration and what it generates.
updated: 2026-12-05
audience: developers
tags: [strata, go, codegen, cli, sqlite, postgres]
---

Go services share the Strata schema with the TypeScript side: `strata generate go` turns it into
typed Go code that runs on a small runtime in the opngw Go SDK
(`github.com/benouarets-dev/opngw-sdk/strata`). Both sides read and write the same tables,
created by the same [migrations](../migrations/index.md). Using the generated code is described
next to TypeScript on every page, in the Go tab of each example: start with
[Drivers](../get-started/drivers.md) and [Selects and joins](../queries/index.md).

```sh
strata generate go --out ./db --package db   # writes db/strata_gen.go
strata generate go --check                   # exit 1 when the file is not up to date (CI)
```

## Configuration

The command reads the same `strata.config.ts` as migrations. Options come from the flags or from
a `go` section:

```ts title="strata.config.ts"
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

## What is generated

For each table:

- a row struct (`Customer`), an insert type (`CustomerInsert`, `strata.Opt` for optional
  fields), an update type (`CustomerUpdate`) and, for composite keys, a key type;
- typed columns (`db.Customers.Name`) for conditions, ordering, joins and selection, and string
  constants of the SQL names;
- conflict targets for upserts (`db.CustomersOnEmail`, one per primary key, unique column,
  unique constraint and unique index);
- search columns as `strata.Search` and pgvector indexes as `strata.VectorIndex`
  (`db.DocsIndexEmbeddingIdx`: method, operator class, `WITH`, and `Distance` of its metric; see
  [Vector search](../queries/vectors.md));
- for tables with relations: `<Row>With` (the loaded relations, the row's `With` field) and
  `<Table>Rel` (`strata.Many` / `strata.One` per relation).

And for the schema: `Queries` (one `strata.Table` per table, `WithTenant`, `Transaction`,
`Batch`) and the `Batch` type.

| Topic                                             | TypeScript and Go                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------------ |
| [Drivers](../get-started/drivers.md)              | `strata.NewSQLite` (SQLite binding), `strata.NewSQL` (`database/sql`)          |
| [Selects and joins](../queries/index.md)          | Get, First, List, Count, Page, conditions, `strata.Select` with joins, raw SQL |
| [Relational queries](../queries/relational.md)    | `With` (eager loading, per-parent limits)                                      |
| [Inserts and upserts](../queries/writes.md)       | Insert, Upsert with typed conflict targets, Update, Delete                     |
| [Batches and transactions](../queries/batches.md) | `Batch`, `Transaction`                                                         |
| [Tenancy](../schema/tenancy.md)                   | `WithTenant`                                                                   |
| [Types and JSON columns](types.md)                | Type mapping, nullability, user types for JSON columns, generators             |
| [Design and tests](design.md)                     | Decisions behind the generator and the runtime, determinism, how it is tested  |

## Errors

`strata.ErrNotFound`, `ErrConflict` (an upsert kept the existing row), `ErrTenant`,
`ErrNoPrimaryKey`, `ErrUnsupported`, `ErrInvalid`; test with `errors.Is`.
