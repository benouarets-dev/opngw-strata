---
title: Batches and transactions
description: Run statements atomically with db.batch — one request on the opngw SQLite binding — or in interactive transactions.
updated: 2026-12-04
audience: developers
tags: [strata, batch, transactions, sqlite, bindings]
---

## Batches

`db.batch([...])` runs statements atomically and returns their results in order, typed per
statement. On the SQLite binding the batch is one request, which the database node runs as one
transaction (the bindings RPC's `batch`, like D1's); on other drivers it is a transaction.

```ts
const [inserted, [count]] = await db.batch([
  db.insert(customers).values({ name: "Dee", email: "dee@example.com" }).returning(),
  db.select({ n: sql<number>`count(*)` }).from(customers),
] as const)
```

If one statement fails, none of them is applied. A batch takes the query builders of `select`,
`insert` (upserts included), `update` and `delete`; relational queries need several round trips
and are not part of it. The Go side has the same: [Upserts and batches in Go](../go/writes.md#batches).

## Transactions

`db.transaction(async (tx) => { … })` commits when the function returns and rolls back when it
throws. Nested transactions are savepoints on PostgreSQL. The SQLite binding has no interactive
transactions: `transaction` throws `UnsupportedError` there; use a batch.
