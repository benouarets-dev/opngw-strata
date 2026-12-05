---
title: Drivers
description: The database drivers of Strata — node:sqlite, the opngw SQLite binding and node-postgres in TypeScript, the SQLite binding and database/sql in Go.
updated: 2026-12-05
audience: developers
tags: [strata, drivers, sqlite, postgres, bindings, go]
---

Strata depends on no database client. In TypeScript a driver is the `Driver` interface
(`execute`, `batch`, `transaction`); in Go it is a `*strata.DB` over the SDK's SQLite binding or
a `database/sql` handle.

| TypeScript                                  | Go                                      | Database                   | Transactions                           |
| ------------------------------------------- | --------------------------------------- | -------------------------- | -------------------------------------- |
| `openSqlite(path)` / `nodeSqliteDriver(db)` | `strata.NewSQL(db, strata.SQLite)`      | SQLite in the process      | interactive                            |
| `bindingDriver(env.cache)`                  | `strata.NewSQLite(cache)`               | SQLite binding on opngw    | batches only                           |
| `nodePostgresDriver(pool)`                  | `strata.NewSQL(db, strata.Postgres)`    | PostgreSQL                 | interactive, nested ones as savepoints |
| `nodePostgresClientDriver(client)`          | (a `database/sql` handle on one `Conn`) | PostgreSQL, one connection | interactive, calls serialized          |

## The SQLite binding

`bindingDriver` takes anything with the `execute()` method of the SDK's SQLite binding, so
`@opngw/sdk` is an optional peer dependency: install it next to Strata when the app runs on
opngw. In Go the runtime lives in the SDK module, so nothing else is needed.

```ts example
import { env } from "@opngw/sdk"
import { bindingDriver, createDb } from "@opngw/strata"
import * as schema from "./schema"

const db = createDb(bindingDriver(env.cache), { schema })
```

```go example
import (
    opngw "github.com/benouarets-dev/opngw-sdk"
    "github.com/benouarets-dev/opngw-sdk/strata"

    "example.com/app/db"
)

env, err := opngw.FromEnv()
cache, err := env.SQLite("cache")
q := db.New(strata.NewSQLite(cache))
```

The SQLite binding of opngw runs every request as one transaction and has no interactive
transactions. A batch sends its statements as one request, so they run atomically; a
transaction fails (`UnsupportedError`, `strata.ErrUnsupported`). How bindings are declared and
what the RPC contract looks like is described in the
[opngw developer documentation](https://developers.opngw.com).

## PostgreSQL

`pg` is an optional peer dependency: the PostgreSQL drivers take your pool or client. In Go any
`database/sql` driver works; the SDK's PostgreSQL binding opens one with pgx's stdlib driver.

```ts example
import pg from "pg"
import { env } from "@opngw/sdk"
import { createDb, nodePostgresDriver } from "@opngw/strata"

const pool = new pg.Pool({ connectionString: (await env.db.info()).connectionString })
const db = createDb(nodePostgresDriver(pool), { schema })
```

```go example
import _ "github.com/jackc/pgx/v5/stdlib"

pg, err := env.Postgres("db")
sqlDB, err := pg.Open(ctx, "pgx", opngw.RoleApp)
q := db.New(strata.NewSQL(sqlDB, strata.Postgres))
```

## Values

On PostgreSQL, `bigint` columns come back as numbers in TypeScript (or as `bigint` with
`{ mode: "bigint" }`) and as `int64` in Go, `bytea` as `Uint8Array` / `[]byte` and `vector` as
`number[]` / `[]float32`. Raw `sql` aggregates such as `count(*)` arrive as strings in
TypeScript unless mapped: ``sql<number>`count(*)`.mapWith(Number)``. On SQLite, booleans are
stored as 0/1 and timestamps as ISO 8601 text in UTC with milliseconds, so text order is time
order, and both runtimes write the same format. The full mapping to Go is in
[Types and JSON columns](../go/types.md).

## Your own driver

In TypeScript, implement `Driver` for another client: `execute(query)` returns columns and rows
as arrays (duplicate column names stay apart), `batch(queries)` runs them all or none, and
`transaction(fn)` hands `fn` a driver bound to the transaction (or throws when there are none;
set `interactiveTransactions` accordingly). In Go, register a `database/sql` driver and pass the
handle to `strata.NewSQL` with its dialect.
