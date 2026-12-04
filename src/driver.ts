import type { DialectName } from "./dialect.js"

export interface DriverQuery {
  sql: string
  params: unknown[]
}

/** One statement's result: rows as arrays so duplicate column names stay apart. */
export interface DriverResult {
  columns: string[]
  rows: unknown[][]
  changes: number
  /**
   * The rowid of the last insert (SQLite): a number within ±(2^53 − 1), the exact decimal string
   * beyond, as `meta.last_row_id` of `@opngw/sdk` and the bindings RPC send it.
   */
  lastInsertId?: RowId | null
}

/** A SQLite rowid, exact: a number within ±(2^53 − 1), a decimal string beyond. */
export type RowId = number | string

const SAFE = BigInt(Number.MAX_SAFE_INTEGER)

/** A rowid as {@link RowId}: `number` when it is safe, else its decimal string. */
export function rowId(value: number | bigint | string): RowId {
  if (typeof value === "number") return value
  const big = BigInt(value)
  return big >= -SAFE && big <= SAFE ? Number(big) : big.toString()
}

/** What Strata runs on. Implement it to plug in another database client. */
export interface Driver {
  readonly dialect: DialectName
  /** Whether `transaction()` supports interactive transactions. */
  readonly interactiveTransactions: boolean
  execute(query: DriverQuery): Promise<DriverResult>
  /** Runs the queries atomically: all or none. */
  batch(queries: DriverQuery[]): Promise<DriverResult[]>
  /** Runs `fn` in a transaction on a driver bound to it; throws when not supported. */
  transaction<T>(fn: (tx: Driver) => Promise<T>): Promise<T>
}
