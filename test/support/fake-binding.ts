import { openSqlite, type SqliteBindingLike } from "../../src/index.js"

/**
 * An in-process stand-in for the SQLite binding of `@opngw/sdk` (`SqliteBinding.execute()`): every
 * call is one request and one transaction (ADR-0064), like the bindings RPC. `requests` counts the
 * calls so tests can assert round trips.
 */
export async function fakeSqliteBinding(): Promise<SqliteBindingLike & { requests: number }> {
  const driver = await openSqlite(":memory:")
  const binding = {
    requests: 0,
    async execute(statements: Parameters<SqliteBindingLike["execute"]>[0]) {
      binding.requests++
      const results = await driver.batch(
        statements.map((s) => ({ sql: s.sql, params: [...(s.params ?? [])] })),
      )
      return results.map((r) => ({
        columns: r.columns,
        rows: r.rows,
        meta: { changes: r.changes, last_row_id: Number(r.lastInsertId ?? 0) },
      }))
    },
  }
  return binding
}

/**
 * The real `@opngw/sdk` binding over RPC v1 against its mock bindings server, when
 * `STRATA_SDK_PATH` points at a built checkout of the SDK package (e.g. `../opngw-sdk/js/sdk`).
 * Strata does not depend on the SDK; this is the optional contract test between the two repos.
 */
export async function sdkSqliteBinding(): Promise<
  (SqliteBindingLike & { readonly requests: number; close(): Promise<void> }) | undefined
> {
  const path = process.env.STRATA_SDK_PATH
  if (!path) return undefined
  const { resolve } = await import("node:path")
  const { pathToFileURL } = await import("node:url")
  const dist = (file: string) => pathToFileURL(resolve(path, "dist", file)).href
  const sdk = (await import(dist("index.js"))) as {
    createEnv(options: { vars: Record<string, string> }): unknown
    sqlite(name: string, env: unknown): SqliteBindingLike
  }
  const testing = (await import(dist("testing/index.js"))) as {
    startMockBindingsServer(bindings: Record<string, { kind: string }>): Promise<{
      url: string
      bindingsJson: string
      requests: unknown[]
      close(): Promise<void>
    }>
  }
  const server = await testing.startMockBindingsServer({ cache: { kind: "sqlite" } })
  const binding = sdk.sqlite(
    "cache",
    sdk.createEnv({
      vars: { OPNGW_BINDINGS_URL: server.url, OPNGW_BINDINGS: server.bindingsJson },
    }),
  )
  return {
    execute: (statements) => binding.execute(statements),
    get requests() {
      return server.requests.length
    },
    close: () => server.close(),
  }
}
