---
title: Drivers
description: The database drivers Strata ships — node:sqlite, the opngw SQLite binding and node-postgres — and what each supports.
updated: 2026-12-04
audience: developers
tags: [strata, drivers, sqlite, postgres, bindings]
---

Strata depends on no database client. A driver is the `Driver` interface (`execute`, `batch`,
`transaction`); Strata ships these:

| Driver                                      | Database                                     | Transactions                           |
| ------------------------------------------- | -------------------------------------------- | -------------------------------------- |
| `openSqlite(path)` / `nodeSqliteDriver(db)` | `node:sqlite` (Node 22.12+)                  | interactive                            |
| `bindingDriver(env.cache)`                  | SQLite binding of `@opngw/sdk` on opngw      | `batch` only                           |
| `nodePostgresDriver(pool)`                  | PostgreSQL through a node-postgres `Pool`    | interactive, nested ones as savepoints |
| `nodePostgresClientDriver(client)`          | PostgreSQL through one connected `pg.Client` | interactive, calls serialized          |

`bindingDriver` takes anything with the `execute()` method of the SDK's SQLite binding, so
`@opngw/sdk` is an optional peer dependency: install it next to Strata when the app runs on
opngw. `pg` is an optional peer as well: the PostgreSQL drivers take your pool or client.

```ts
import { env } from "@opngw/sdk"
import { bindingDriver, createDb } from "@opngw/strata"
import * as schema from "./schema"

const db = createDb(bindingDriver(env.cache), { schema })
```

```ts
import pg from "pg"
import { env } from "@opngw/sdk"
import { createDb, nodePostgresDriver } from "@opngw/strata"

const pool = new pg.Pool({ connectionString: (await env.db.info()).connectionString })
const db = createDb(nodePostgresDriver(pool), { schema })
```

## The SQLite binding

The SQLite binding of opngw runs every request as one transaction and has no interactive
transactions. `db.batch([...])` sends its statements as one request, so they run atomically;
`db.transaction(fn)` fails with `UnsupportedError`. How bindings are declared and what the RPC
contract looks like is described in the
[opngw developer documentation](https://developers.opngw.com).

## Values

On PostgreSQL, `bigint` columns come back as numbers (or as `bigint` with `{ mode: "bigint" }`),
`bytea` as `Uint8Array` and `vector` as `number[]`. Raw `sql` aggregates such as `count(*)`
arrive as strings unless mapped: ``sql<number>`count(*)`.mapWith(Number)``. On SQLite, booleans
are stored as 0/1 and timestamps as ISO 8601 text in UTC with milliseconds, so text order is
time order.

## Your own driver

Implement `Driver` for another client: `execute(query)` returns columns and rows as arrays
(duplicate column names stay apart), `batch(queries)` runs them all or none, and
`transaction(fn)` hands `fn` a driver bound to the transaction (or throws when there are none;
set `interactiveTransactions` accordingly).
