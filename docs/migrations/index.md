---
title: Migrations
description: Generate numbered SQL migrations from the schema and apply them with the strata CLI, on SQLite and PostgreSQL.
updated: 2026-12-05
audience: developers
tags: [strata, migrations, cli, sqlite, postgres]
---

The schema is the source of truth. `strata generate` compares it with the snapshot of the last
migration and writes the next numbered SQL file; `strata migrate` applies the pending files.

```ts title="strata.config.ts"
import { env } from "@opngw/sdk"
import { bindingDriver } from "@opngw/strata"
import { defineConfig } from "@opngw/strata/migrate"

export default defineConfig({
  dialect: "sqlite", // or "postgres"
  schema: "./src/db/schema.ts",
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
- **Destructive** migrations start with `-- strata:destructive <reason>`; `migrate` refuses them
  without `--allow-destructive`.
- **PostgreSQL:** every migration runs in its own transaction under `pg_advisory_xact_lock`.
  Covers pgvector, `pgEnum` types, indexes with `USING`, operator classes and `WITH`, row-level
  security and policies, and in-place `ALTER TABLE`.
- **SQLite:** every migration is one batch (one request and one transaction on the binding).
  Changes SQLite cannot alter in place rebuild the table, marked `-- strata:foreign-keys-off`.
- **Defaults:** database defaults are DDL; [portable generators](../schema/defaults.md) and
  `$defaultFn` are not, so they never cause a migration.
- **Go:** a Go service reads and writes the tables these migrations create; apply them with the
  same CLI (it is the only migrator). After a schema change regenerate the Go code as well:
  `strata generate go --check` fails while `strata_gen.go` is stale
  ([Go code generation](../go/index.md)).
- In code: `generateMigration`, `readMigrations`, `migrate(driver, migrations, options)` and,
  for tests, `createSchema(driver, schema)` from `@opngw/strata/migrate`.
