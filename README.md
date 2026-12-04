# Strata

Strata is the ORM of [opngw](https://opngw.com): the schema as TypeScript code, typed queries with
inferred result types, relational queries without N+1, and SQL migrations generated from the schema. It speaks SQLite
and PostgreSQL (with pgvector) and runs on any driver that implements a small interface.

```sh
pnpm add @opngw/strata
```

| Package                                       | Repository                                               | Status |
| --------------------------------------------- | -------------------------------------------------------- | ------ |
| `@opngw/strata`                               | this one                                                 | 0.1    |
| `@opngw/sdk` (bindings client, optional peer) | [opngw-sdk](https://github.com/benouarets-dev/opngw-sdk) | 0.1    |

## Schema and queries

```ts
import { createDb, eq, integer, openSqlite, relations, table, text, timestamp } from "@opngw/strata"

export const customers = table("customers", {
  id: integer().primaryKey().identity(),
  name: text().notNull(),
  createdAt: timestamp().notNull().defaultNow(),
})
export const orders = table("orders", {
  id: integer().primaryKey().identity(),
  customerId: integer()
    .notNull()
    .references(() => customers.id, { onDelete: "cascade" }),
})
export const customersRelations = relations(customers, ({ many }) => ({ orders: many(orders) }))

const db = createDb(await openSqlite("app.db"), {
  schema: { customers, orders, customersRelations },
})

const [ada] = await db.insert(customers).values({ name: "Ada" }).returning()
const rows = await db.select().from(customers).where(eq(customers.name, "Ada"))
const withOrders = await db.query.customers.findMany({ with: { orders: true } }) // one query per level
```

- Portable column types (`text`, `varchar`, `enumeration`, `integer`, `bigint`, `real`, `boolean`,
  `timestamp`, `json`, `uuid`, `blob`) and PostgreSQL-only ones (`jsonb`, `.array()`, `pgEnum`,
  `vector(n)`); `pgTable`/`sqliteTable` pin a table to one dialect.
- Indexes (including `.using("hnsw").ops("vector_cosine_ops").with({ m: 16 })`), composite primary
  keys, unique constraints, foreign keys, checks, row-level security policies and tenant columns.
- `select` with joins, grouping and `having`; `insert` with upsert; `update`; `delete`; `returning`
  everywhere; the `sql` tag with bound parameters; `l2Distance`, `cosineDistance`, `innerProduct`.
- `db.batch([...])` is atomic; `db.transaction(fn)` where the driver has interactive transactions
  (nested ones are savepoints on PostgreSQL).
- `db.withTenant(id, fn)` scopes every query on tables with `tenant(t.orgId)`: reads, joins and
  relational queries are filtered, inserts get the column filled in, and writes to another tenant
  throw. On PostgreSQL `fn` runs in a transaction with `set_config('app.tenant_id', id, true)`, so
  the row-level security policy from the migrations applies too. The insert type still lists the
  tenant column as required; pass it, or leave it out with a cast until a tenant-aware type lands.

## Drivers

Strata depends on no database client. A driver is the `Driver` interface (`execute`, `batch`,
`transaction`); Strata ships these:

| Driver                                      | Database                                     | Transactions                           |
| ------------------------------------------- | -------------------------------------------- | -------------------------------------- |
| `openSqlite(path)` / `nodeSqliteDriver(db)` | `node:sqlite` (Node 22.12+)                  | interactive                            |
| `bindingDriver(env.cache)`                  | SQLite binding of `@opngw/sdk` on opngw      | `batch` only                           |
| `nodePostgresDriver(pool)`                  | PostgreSQL through a node-postgres `Pool`    | interactive, nested ones as savepoints |
| `nodePostgresClientDriver(client)`          | PostgreSQL through one connected `pg.Client` | interactive, calls serialized          |

`bindingDriver` takes anything with the `execute()` method of the SDK's SQLite binding, so
`@opngw/sdk` is an **optional peer dependency**: install it next to Strata when the app runs on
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

On PostgreSQL, `bigint` columns come back as numbers (or as `bigint` with `{ mode: "bigint" }`),
`bytea` as `Uint8Array` and `vector` as `number[]`. Raw `sql` aggregates such as `count(*)` arrive
as strings unless mapped: ``sql<number>`count(*)`.mapWith(Number)``.

## Migrations

The schema is the source of truth. `strata generate` compares it with the snapshot of the last
migration and writes the next numbered SQL file; `strata migrate` applies the pending files.

```ts
// strata.config.ts
import { env } from "@opngw/sdk"
import { bindingDriver } from "@opngw/strata"
import { defineConfig } from "@opngw/strata/migrate"

export default defineConfig({
  dialect: "sqlite", // or "postgres"
  schema: "./src/db/schema.ts", // or the module itself
  out: "./migrations", // SQL files and snapshot.json, both committed
  driver: () => bindingDriver(env.cache), // for `strata migrate`
})
```

```sh
strata generate --name add_profiles   # migrations/0002_add_profiles.sql
strata check                          # exit 1 when the schema has changes without a migration
strata migrate                        # apply pending migrations
strata migrate --allow-destructive    # also those that drop tables or columns or change types
```

- **Files** are plain SQL, statements separated by `-- strata:break`. Review them and edit them
  where needed (renames show up as a drop and an add); once applied, a file must not change: its
  SHA-256 is recorded in `strata_migrations`.
- **Destructive** migrations (dropped tables or columns, changed column types) start with
  `-- strata:destructive <reason>`; `migrate` refuses them without `--allow-destructive`.
- **PostgreSQL:** every migration runs in its own transaction under `pg_advisory_xact_lock`, so
  parallel deploys apply each one once. Covers `CREATE EXTENSION IF NOT EXISTS vector` for vector
  columns, `pgEnum` types (new values with `ALTER TYPE … ADD VALUE`; removing values needs a
  hand-written migration), indexes with `USING`, operator classes and `WITH`, row-level security
  (`ENABLE`/`FORCE`) and policies, and in-place `ALTER TABLE` for columns and constraints.
- **SQLite:** every migration is one batch, so one request and one transaction on the opngw SQLite
  binding. New columns use `ALTER TABLE … ADD COLUMN` where SQLite allows it; other changes rebuild
  the table (new table, copy, swap), marked `-- strata:foreign-keys-off` so the copy does not
  trigger `ON DELETE` actions. Foreign keys are checked after the rebuild. `PRAGMA foreign_keys` is
  per connection: on the binding the rebuild relies on the database node running the batch on the
  connection that got the pragma.
- **Tenancy:** `tenant(t.orgId)` adds the policy `<table>_tenant_isolation`
  (`org_id = NULLIF(current_setting('app.tenant_id', true), '')::<type>`) and forces row-level
  security, so the table owner is bound to it as well; `db.withTenant(id, fn)` sets the setting.
  Outside `withTenant` an application role sees no rows of tenant tables; superusers and roles
  with `BYPASSRLS` skip policies (use them for admin work only).
- In code: `generateMigration`, `readMigrations`, `migrate(driver, migrations, options)` and, for
  tests and prototypes without files, `createSchema(driver, schema)` from `@opngw/strata/migrate`.

## Go

Go services use the same schema: `strata generate go` writes typed Go code for the Strata runtime
of the opngw Go SDK (`github.com/benouarets-dev/opngw-sdk/strata`), on the SDK's SQLite binding
or on `database/sql` with PostgreSQL (pgx) or SQLite.

```sh
strata generate go --out ./db --package db   # db/strata_gen.go: rows, typed columns, Queries
strata generate go --check                   # exit 1 when the file is not up to date
```

```go
q := db.New(strata.NewSQLite(cache)) // or strata.NewSQL(sqlDB, strata.Postgres)
c, err := q.Customers.Insert(ctx, db.CustomerInsert{Name: "Ada"})
rows, err := q.Customers.List(ctx, strata.Where(db.Customers.Name.Eq("Ada")), strata.Limit(20))
page, err := q.Customers.Page(ctx, cursor, 20, strata.OrderBy(db.Customers.CreatedAt.Desc()))
err = q.WithTenant(ctx, orgID, func(q *db.Queries) error { … })
```

A struct per table, insert and update types (`strata.Opt` for optional fields), keys (composite
ones as a struct), `Get`/`First`/`List`/`Count`/`Page` (cursor)/`Insert`/`Update`/`Delete`, and
tenancy like `db.withTenant`. Values are stored as the TypeScript side stores them. Type mapping,
options and the reasons behind them: [docs/go.md](docs/go.md).

## Development

```sh
pnpm install
scripts/check.sh   # install, prettier, eslint, typecheck, tests, build, gitleaks
pnpm test          # tests only
```

- **PostgreSQL tests** run when `STRATA_TEST_PG_URL` is set (a server with pgvector), or when
  `~/.config/opngw-dev-pg-url` holds such a URL. Each run creates its own schema and drops it.
- **Go code generation** has golden files in `test/golden/go` (`UPDATE_GOLDEN=1 pnpm test`
  rewrites them). opngw-sdk runs a copy against real databases (`integration/testschema`);
  `STRATA_GO_SDK_PATH=../opngw-sdk pnpm test` checks that the copy is current and builds.
- **Contract tests against `@opngw/sdk`:** Strata does not install the SDK. Point
  `STRATA_SDK_PATH` at a built checkout of the SDK package and the SQLite tests also run through
  the real SDK over its mock bindings server:

  ```sh
  (cd ../opngw-sdk/js && pnpm install && pnpm build)
  STRATA_SDK_PATH=../opngw-sdk/js/sdk pnpm test
  ```

  To try an unreleased SDK in an app together with Strata, link it there
  (`pnpm add @opngw/sdk@link:../opngw-sdk/js/sdk`), not in this repository.

## Release

`@opngw/strata` is released on its own, independently of `@opngw/sdk`:

1. Raise `version` in `package.json` (`X.Y.Z`, or `X.Y.Z-beta.N` for a beta) and commit.
2. Run `scripts/check.sh`, then tag and push: `git tag -a vX.Y.Z -m "@opngw/strata X.Y.Z"`,
   `git push origin vX.Y.Z`.
3. The workflow `.github/workflows/release.yml` runs the gate (with a pgvector PostgreSQL service)
   and `npm publish --access public --provenance` under the dist-tag `latest`, or `beta` for a
   prerelease. It authenticates with npm trusted publishing (OIDC, no stored token); the secret `NPM_TOKEN`
   is only a fallback.

One-time setup on npm (needs the `opngw` npm organization, 2FA and npm >= 11.15): publish the first
version from a machine with `scripts/publish.sh` (trusted publishing needs an existing package),
then trust this workflow:

```sh
npm trust github @opngw/strata --repo benouarets-dev/opngw-strata --file release.yml --allow-publish
```

Fallback from a machine: `scripts/publish.sh` (gate, `npm publish`, local tag; no provenance).
`OPNGW_PUBLISH_DRY_RUN=1 scripts/publish.sh` shows what would be published.

## License

AGPL-3.0-only, like opngw.
