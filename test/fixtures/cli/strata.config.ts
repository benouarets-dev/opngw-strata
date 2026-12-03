import { openSqlite } from "../../../src/index.js"
import { defineConfig } from "../../../src/migrate/index.js"
import { schemaVersion } from "../evolution.js"

// Used by test/migrations.test.ts: the folder, the database and the schema version come from the
// environment of the test.
export default defineConfig({
  dialect: "sqlite",
  schema: schemaVersion(Number(process.env.STRATA_TEST_VERSION ?? 1) as 1 | 2 | 3),
  out: process.env.STRATA_TEST_OUT!,
  driver: () => openSqlite(process.env.STRATA_TEST_DB!),
})
