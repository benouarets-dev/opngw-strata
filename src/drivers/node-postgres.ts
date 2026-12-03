import type { Driver, DriverQuery, DriverResult } from "../driver.js"

/** A query as node-postgres takes it; rows come back as arrays so duplicate names stay apart. */
export interface PgQueryConfig {
  text: string
  values: unknown[]
  rowMode: "array"
}

export interface PgQueryResultLike {
  fields: { name: string }[]
  rows: unknown[][]
  rowCount: number | null
}

/** What the driver uses of a `pg.Client` (or a client checked out of a pool). */
export interface PgClientLike {
  query(config: PgQueryConfig): Promise<PgQueryResultLike>
}

/** What the driver uses of a `pg.Pool`. */
export interface PgPoolLike extends PgClientLike {
  connect(): Promise<PgClientLike & { release(err?: Error | boolean): void }>
}

function toResult(result: PgQueryResultLike): DriverResult {
  return {
    columns: result.fields.map((f) => f.name),
    rows: result.rows,
    changes: result.rowCount ?? 0,
  }
}

function run(client: PgClientLike, query: DriverQuery): Promise<DriverResult> {
  return client.query({ text: query.sql, values: query.params, rowMode: "array" }).then(toResult)
}

/** Connections whose ROLLBACK failed: a pool must not hand them out again. */
const broken = new WeakSet<PgClientLike>()

async function inTransaction<T>(client: PgClientLike, fn: () => Promise<T>): Promise<T> {
  await run(client, { sql: "BEGIN", params: [] })
  try {
    const out = await fn()
    await run(client, { sql: "COMMIT", params: [] })
    return out
  } catch (err) {
    try {
      await run(client, { sql: "ROLLBACK", params: [] })
    } catch {
      broken.add(client)
    }
    throw err
  }
}

/**
 * The driver bound to one connection inside a transaction. A nested `transaction()` becomes a
 * savepoint, so `withTenant` and `transaction` compose.
 */
function transactionDriver(client: PgClientLike, depth = 0): Driver {
  const self: Driver = {
    dialect: "postgres",
    interactiveTransactions: true,
    execute: (q) => run(client, q),
    async batch(queries) {
      return self.transaction(async () => {
        const out: DriverResult[] = []
        for (const q of queries) out.push(await run(client, q))
        return out
      })
    },
    async transaction<T>(fn: (tx: Driver) => Promise<T>): Promise<T> {
      const name = `strata_sp_${depth + 1}`
      await run(client, { sql: `SAVEPOINT ${name}`, params: [] })
      try {
        const out = await fn(transactionDriver(client, depth + 1))
        await run(client, { sql: `RELEASE SAVEPOINT ${name}`, params: [] })
        return out
      } catch (err) {
        await run(client, { sql: `ROLLBACK TO SAVEPOINT ${name}`, params: [] })
        throw err
      }
    },
  }
  return self
}

async function runBatch(client: PgClientLike, queries: DriverQuery[]): Promise<DriverResult[]> {
  return inTransaction(client, async () => {
    const out: DriverResult[] = []
    for (const q of queries) out.push(await run(client, q))
    return out
  })
}

/**
 * A PostgreSQL driver over a node-postgres pool (`new pg.Pool(...)`). Single statements go to the
 * pool; `batch` and `transaction` check out one client and run `BEGIN`/`COMMIT`/`ROLLBACK` on it.
 * `pg` is not a dependency of Strata: pass your own pool.
 */
export function nodePostgresDriver(pool: PgPoolLike): Driver {
  const withClient = async <T>(fn: (client: PgClientLike) => Promise<T>): Promise<T> => {
    const client = await pool.connect()
    try {
      return await fn(client)
    } finally {
      client.release(broken.has(client))
    }
  }
  return {
    dialect: "postgres",
    interactiveTransactions: true,
    execute: (q) => run(pool, q),
    batch: (queries) =>
      queries.length ? withClient((c) => runBatch(c, queries)) : Promise.resolve([]),
    transaction: (fn) =>
      withClient((client) => inTransaction(client, () => fn(transactionDriver(client)))),
  }
}

/**
 * A PostgreSQL driver over one connected `pg.Client`. Calls are serialized, so a transaction
 * never interleaves with other statements on the same connection.
 */
export function nodePostgresClientDriver(client: PgClientLike): Driver {
  let lock: Promise<unknown> = Promise.resolve()
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = lock.then(fn)
    lock = next.catch(() => undefined)
    return next
  }
  return {
    dialect: "postgres",
    interactiveTransactions: true,
    execute: (q) => exclusive(() => run(client, q)),
    batch: (queries) =>
      queries.length ? exclusive(() => runBatch(client, queries)) : Promise.resolve([]),
    transaction: (fn) =>
      exclusive(() => inTransaction(client, () => fn(transactionDriver(client)))),
  }
}
