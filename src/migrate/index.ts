export {
  snapshotSchema,
  schemaTables,
  emptySnapshot,
  SNAPSHOT_VERSION,
  type Snapshot,
  type TableSnapshot,
  type ColumnSnapshot,
} from "./snapshot.js"
export { diffSnapshots, createStatements, type MigrationPlan } from "./diff.js"
export {
  readMigrations,
  readSnapshot,
  writeMigration,
  renderMigration,
  parseMigration,
  STATEMENT_BREAK,
  DESTRUCTIVE_MARKER,
  FOREIGN_KEYS_OFF_MARKER,
  SNAPSHOT_FILE,
  type Migration,
} from "./files.js"
export {
  generateMigration,
  pendingChanges,
  createSchema,
  type GenerateOptions,
  type GenerateResult,
} from "./generate.js"
export { migrate, MigrationError, type MigrateOptions, type MigrateResult } from "./migrator.js"
export {
  defineConfig,
  loadConfig,
  CONFIG_FILES,
  type StrataConfig,
  type GoConfig,
  type LoadedConfig,
} from "./config.js"
export { generateGo, goName, singular, GO_FILE, GO_RUNTIME, type GoOptions } from "../codegen/go.js"
