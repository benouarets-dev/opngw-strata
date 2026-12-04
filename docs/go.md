# Go code generation

Go services share the Strata schema with the TypeScript side: `strata generate go` turns the
schema into typed Go code that runs on a small runtime in the opngw Go SDK. Both sides read and
write the same tables, created by the same migrations.

```sh
strata generate go --out ./db --package db   # writes db/strata_gen.go
strata generate go --check                   # exit 1 when the file is not up to date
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

c, err := q.Customers.Insert(ctx, db.CustomerInsert{Name: "Ada", Ref: ref})
c, err = q.Customers.Get(ctx, c.ID)                     // strata.ErrNotFound when missing
rows, err := q.Customers.List(ctx,
	strata.Where(db.Customers.Tier.Eq(db.CustomerTierPro), db.Customers.DeletedAt.IsNull()),
	strata.OrderBy(db.Customers.CreatedAt.Desc()), strata.Limit(20))
page, err := q.Customers.Page(ctx, cursor, 20, strata.OrderBy(db.Customers.CreatedAt.Desc()))
c, err = q.Customers.Update(ctx, c.ID, db.CustomerUpdate{Name: strata.Some("Grace"), DeletedAt: strata.Null[time.Time]()})
n, err := q.Customers.UpdateWhere(ctx, db.CustomerUpdate{Active: strata.Some(false)}, db.Customers.Tier.Eq(db.CustomerTierFree))
err = q.Customers.Delete(ctx, c.ID)
n, err = q.Customers.DeleteWhere(ctx, db.Customers.DeletedAt.IsNotNull())

err = q.WithTenant(ctx, orgID, func(q *db.Queries) error { … }) // like db.withTenant
err = q.Transaction(ctx, func(q *db.Queries) error { … })       // database/sql only
```

## Decisions

### CLI

`strata generate go` is a subcommand of the existing `generate` and reads the same
`strata.config.ts` (schema, dialect). Its options come from the flags or from a `go` section:

```ts
export default defineConfig({
  dialect: "postgres",
  schema: "./src/db/schema.ts",
  go: { out: "../api/db", package: "db", names: { people: "Person" } },
})
```

- `--out` (default `go.out`, else `./db` next to the config) and `--package` (default
  `go.package`, else the folder's name). The file is always `strata_gen.go`.
- `--check` compares instead of writing, for CI and `scripts/check.sh` of the Go service.
- The config's dialect is checked the way `strata generate` checks it (a `pgTable` in a SQLite
  config fails). The generated code itself is dialect-neutral: portable tables run on either
  database; tables pinned with `pgTable`/`sqliteTable` carry their dialect, and the runtime
  refuses them on the other one (`strata.ErrUnsupported`).
- `generateGo(schema, options)` is exported from `@opngw/strata/migrate` for build tools.

### Where the runtime lives

In the Go SDK module, package `github.com/benouarets-dev/opngw-sdk/strata`, so a Go service
needs one module for bindings and queries. It uses the standard library and the SDK's own
package only; the SDK module still has no dependencies and its zip holds Go files only (the JS
workspace and the integration tests are modules of their own). The generated file imports
`context`, `encoding/json` and `time` where needed, and the runtime.

Generated code is mostly data: a `strata.Define[Row, Insert, Update, Key]` call per table with
its columns and four small mapping functions, typed columns (`strata.Col[T]`), and `Queries`.
The SQL is built by the runtime's generic `strata.Table`, so fixes in it reach every generated
package without regenerating.

### Type mapping

| Strata column                      | Go field (NOT NULL)     | Nullable                    | SQLite storage                          | PostgreSQL                 |
| ---------------------------------- | ----------------------- | --------------------------- | --------------------------------------- | -------------------------- |
| `text`, `varchar`                  | `string`                | `*string`                   | `text`                                  | `text`, `varchar(n)`       |
| `enumeration`, `text(…, { enum })` | `<Row><Field>` + consts | `*<Row><Field>`             | `text` + CHECK                          | `text` + CHECK             |
| `pgEnum("mood", …)`                | `Mood` + consts         | `*Mood`                     | (PostgreSQL only)                       | `"mood"`                   |
| `integer`                          | `int32`                 | `*int32`                    | `integer`                               | `integer`                  |
| `bigint` (both modes)              | `int64`                 | `*int64`                    | `integer`; > 2^53 as decimal text (RPC) | `bigint`                   |
| `real`                             | `float64`               | `*float64`                  | `real`                                  | `double precision`         |
| `boolean`                          | `bool`                  | `*bool`                     | `integer` 0/1                           | `boolean`                  |
| `timestamp`                        | `time.Time` (UTC)       | `*time.Time`                | ISO 8601 text, UTC, milliseconds        | `timestamptz`, `timestamp` |
| `json`, `jsonb`                    | `json.RawMessage`       | `json.RawMessage`, nil NULL | `text`                                  | `json`, `jsonb`            |
| `uuid`                             | `string`                | `*string`                   | `text`                                  | `uuid`                     |
| `blob`                             | `[]byte`                | `[]byte`, nil NULL          | `blob`                                  | `bytea`                    |
| `vector(n)`                        | `[]float32`             | `[]float32`, nil NULL       | (PostgreSQL only)                       | `vector(n)`                |
| `T.array()`                        | `[]T`                   | `[]T`, nil NULL             | (PostgreSQL only)                       | `T[]`                      |

- **Nullability:** pointers for scalars (they compose with generics and JSON, and match TS's
  `T | null`); slices use nil for NULL, like `database/sql` does for `[]byte`. Array elements
  are never NULL in Go (scanning one fails). Blob and vector arrays are not generated.
- **Big integers:** the bindings RPC sends integers beyond ±(2^53 − 1) as decimal strings
  (ADR-0083); the runtime parses them exactly, and `integer` columns check the int32 range.
- **Timestamps on SQLite** are written as `2006-01-02T15:04:05.000Z`, exactly like
  `Date.toISOString()` and `defaultNow()`'s `strftime`, so text order is time order (cursors
  compare them as text) and the TypeScript side reads Go's rows. Reads accept every format
  SQLite and PostgreSQL produce and return UTC.
- **JSON** stays raw (`json.RawMessage`): `$type<T>()` is a TypeScript type, not a Go one;
  unmarshal into your own type. The runtime refuses invalid JSON before it reaches the database.
- **Enums** are named string types with one constant per value (`CustomerTierPro`).
- **Arrays and vectors** go over the wire in PostgreSQL's text form and are selected as
  `::text`, so pgx, lib/pq and the SDK's binding all hand them over the same way.

### Inserts and updates

`<Row>Insert` has plain fields for NOT NULL columns without a default and `strata.Opt[T]` for
the others (identity, `default`, `defaultNow`, `defaultRandom`, nullable, tenant column);
unset, the column is left out of the `INSERT`. `strata.Opt[*T]` set to nil writes NULL. Defaults
written in JavaScript (`$defaultFn`) cannot run in Go: those columns are required (the type's
comment lists them). `uuid().defaultRandom()` is filled in by the runtime on SQLite, as on the
TypeScript side.

`<Row>Update` has `strata.Opt[T]` for every column; `strata.Some(v)` writes, `strata.Null[T]()`
writes NULL. `UpdateWhere` and `DeleteWhere` need a condition; `strata.All()` makes "every row"
explicit.

### Keys, filters, ordering, pagination

- `Get`, `Update`, `Delete` take the key: the column's type, or `<Row>Key` for composite keys.
  Tables without a primary key get `strata.NoKey` and `strata.ErrNoPrimaryKey`.
- Typed columns live in a value named like the table (`db.Customers.Name`): `Eq`, `Ne`, `Lt`,
  `Le`, `Gt`, `Ge`, `In`, `NotIn`, `Like`, `IsNull`, `IsNotNull`, `Asc`, `Desc`; combine with
  `strata.And`, `Or`, `Not`. String constants (`CustomersTable`, `CustomersColumnCreatedAt`)
  are there for raw SQL.
- `Page(ctx, cursor, limit, opts…)` is keyset pagination: the `OrderBy` terms plus the primary
  key as tiebreaker, `(a, b, id) > (…)` expanded per direction. The cursor is opaque (base64 of
  the ordering and the last row's values, integers as text) and fails with `strata.ErrInvalid`
  on another ordering. Ordering columns must be NOT NULL scalars.

### Tenancy

As `db.withTenant` in TypeScript: `q.WithTenant(ctx, id, fn)` scopes tables with
`tenant(t.orgId)`. Reads, counts, updates and deletes get `org_id = id`; inserts fill an unset
tenant column; a write that names another tenant fails with `strata.ErrTenant`, and so does an
insert outside `WithTenant` that leaves the tenant column unset. On PostgreSQL `fn` runs in a
transaction that calls `set_config(<setting>, id, true)` for every tenant setting of the schema
(default `app.tenant_id`), so the `<table>_tenant_isolation` policy of the migrations, forced
on the owner, applies to the same rows. Outside `WithTenant`, an application role sees none.

### Transactions

The SQLite binding runs every call as one transaction and has no interactive ones:
`Transaction` fails with `strata.ErrUnsupported` there, as `db.transaction` does in TypeScript.
On `database/sql`, transactions nest as savepoints.

### Determinism and tests

The file starts with `// Code generated by strata generate go. DO NOT EDIT.`, lists tables in
the order of their SQL names (not the module's export order) and is already in gofmt's layout
(the generator aligns fields as gofmt does; no Go toolchain needed). Tests:

- `test/codegen-go.test.ts`: golden files `test/golden/go/` (the code and the SQLite and
  PostgreSQL migrations of `test/fixtures/go/schema.ts`), `gofmt -l` when Go is installed,
  naming, errors and the CLI. `UPDATE_GOLDEN=1 pnpm test` rewrites the golden files.
- opngw-sdk keeps a copy in `integration/testschema` and runs it against SQLite
  (modernc.org/sqlite), the SQLite binding of the bindings RPC (contract tests) and PostgreSQL
  as a role without superuser rights. `STRATA_GO_SDK_PATH=../opngw-sdk pnpm test` checks that
  the copy is current and that it builds.

## Not yet

Batches (atomic multi-statement writes on the SQLite binding), joins and relations, upserts,
`RETURNING` of chosen columns, and Go types for JSON columns.
