# Strata

Strata is the ORM of [opngw](https://opngw.com): the schema as TypeScript code, typed queries with
inferred result types, relational queries without N+1, and SQL migrations generated from the schema. It speaks SQLite
and PostgreSQL (with pgvector) and runs on any driver that implements a small interface; Go services get typed code
from the same schema.

**Documentation: [strata.opngw.com](https://strata.opngw.com)** (built from [`docs/`](docs/)). opngw itself is
documented at [developers.opngw.com](https://developers.opngw.com).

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
- Indexes, for pgvector `vectorIndex(name).on(col).hnsw({ metric })` or
  `.ivfflat({ metric, lists })` (the same DDL as `.using("hnsw").ops("vector_cosine_ops")`),
  composite primary keys, unique constraints, foreign keys, checks, row-level security policies
  and tenant columns.
- Relations: `one`, `many` and many-to-many `many(target, { through: joinTable })`, loaded by
  `db.query.<table>.findMany({ with })` in one query per level.
- Defaults: database defaults, portable generators `defaultGenerator("uuid" | "uuidv7" | "ulid" |
"nanoid" | "now")` that TypeScript and Go both run, and `$defaultFn` for TypeScript-only code.
- `select` with joins, grouping and `having`; `insert` with upsert (`onConflictDoUpdate` /
  `onConflictDoNothing` on a primary key or unique index); `update`; `delete`; `returning`
  everywhere; the `sql` tag with bound parameters; `cosineDistance`, `l2Distance`, `innerProduct`,
  `l1Distance` as typed select fields and `orderBy` terms (Go: `strata.CosineDistance`, …). See
  [Vector search](docs/queries/vectors.md).
- Full-text search: `tsvector(name, { source, config, weights })` is a generated `tsvector` column
  with a GIN index on PostgreSQL and an FTS5 table with external content, synced by triggers, on
  SQLite; `match`, `rank` and `headline` (web search query syntax) work the same on both and in
  Go. See [Full-text search](docs/queries/search.md).
- `db.batch([...])` is atomic; `db.transaction(fn)` where the driver has interactive transactions
  (nested ones are savepoints on PostgreSQL).
- `db.withTenant(id, fn)` scopes every query on tables with `tenant(t.orgId)`: reads, joins and
  relational queries (many-to-many join tables included) are filtered, inserts get the column
  filled in, upserts update only the tenant's rows, and writes to another tenant throw. On PostgreSQL `fn` runs in a transaction with `set_config('app.tenant_id', id, true)`, so
  the row-level security policy from the migrations applies too. The insert type still lists the
  tenant column as required; pass it, or leave it out with a cast until a tenant-aware type lands.

## Drivers, migrations, Go

- **Drivers:** `openSqlite` / `nodeSqliteDriver` (`node:sqlite`), `bindingDriver(env.cache)` (the
  SQLite binding of `@opngw/sdk`, an optional peer: `batch` only, no interactive transactions),
  `nodePostgresDriver(pool)` and `nodePostgresClientDriver(client)` (`pg`, an optional peer).
  See [Drivers](docs/get-started/drivers.md).
- **Migrations:** `strata generate` writes the next numbered SQL file from the schema,
  `strata check` fails on changes without a migration, `strata migrate` applies them (destructive
  ones only with `--allow-destructive`). See [Migrations](docs/migrations/index.md).
- **Go:** `strata generate go --out ./db --package db` writes typed Go code for the Strata runtime
  of the opngw Go SDK (`github.com/benouarets-dev/opngw-sdk/strata`), on the SQLite binding or
  `database/sql` (PostgreSQL through pgx, or SQLite). See [Go code generation](docs/go/index.md).

```go
q := db.New(strata.NewSQLite(cache)) // or strata.NewSQL(sqlDB, strata.Postgres)
c, err := q.Customers.Insert(ctx, db.CustomerInsert{Name: "Ada"})
rows, err := q.Customers.List(ctx, strata.Where(db.Customers.Active.Eq(true)),
	db.CustomersRel.Orders.With(strata.Limit(3), db.OrdersRel.Tags.With())) // relations, no N+1
lines, err := strata.Select(ctx, strata.From(q.Customers).LeftJoinRel(db.CustomersRel.Orders),
	func(r *Line) []strata.Field { return []strata.Field{db.Customers.Name.Into(&r.Name), db.Orders.ID.IntoPtr(&r.Order)} })
tag, err := q.Tags.Upsert(ctx, db.TagInsert{Name: "red"}, db.TagsOnOrgIDName.DoUpdate(db.Tags.Uses))
b := q.Batch() // one request, one transaction on the SQLite binding
ada := b.Customers.Insert(db.CustomerInsert{Name: "Ada"})
err = b.Run(ctx)
err = q.WithTenant(ctx, orgID, func(q *db.Queries) error { … })
```

JSON columns can have Go types of their own (`json().goType("model.Settings", "example.com/app/model")`);
portable generators run in Go as in TypeScript. Type mapping and design: [Types and JSON columns](docs/go/types.md),
[Design and tests](docs/go/design.md).

## Development

```sh
pnpm install
scripts/check.sh        # install, prettier, eslint, typecheck, tests, build, docs, gitleaks
scripts/check-docs.sh   # docs/ only: markdownlint, front matter, toc.yml, links
pnpm test          # tests only
```

- **PostgreSQL tests** run when `STRATA_TEST_PG_URL` is set (a server with pgvector), or when
  `~/.config/opngw-dev-pg-url` holds such a URL. Each run creates its own schema and drops it.
- **Documentation** lives in [`docs/`](docs/) in the format of opngw's docs: area folders with a
  `toc.yml` and an `index.md`, a root `toc.yml`, front matter (`title`, `description`, `updated`,
  `audience`, `tags`) and no H1, images in `docs/assets/`, relative `.md` links. opngw-developers
  builds strata.opngw.com from it: a push to `main` that changes `docs/` runs
  `.github/workflows/rebuild-site.yml`, which checks `docs/` and sends a `repository_dispatch`
  (`strata-docs-updated`) to opngw-developers, whose deploy workflow rebuilds and deploys the site.
  It needs the secret `DEVELOPERS_DISPATCH_TOKEN` (a fine-grained token with "Contents: read and
  write" on `benouarets-dev/opngw-developers`); without it the dispatch is skipped.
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
