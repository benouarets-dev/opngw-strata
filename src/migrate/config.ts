import { access } from "node:fs/promises"
import { dirname, isAbsolute, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { DialectName } from "../dialect.js"
import type { Driver } from "../driver.js"
import { StrataError } from "../errors.js"

/** `strata.config.ts`: where the schema and the migrations live, and how to reach the database. */
export interface StrataConfig {
  dialect: DialectName
  /** The schema module (`import * as schema`) or its path, relative to the config file. */
  schema: Record<string, unknown> | string
  /** Folder of the migration files and the snapshot (default `./migrations`). */
  out?: string
  /** Opens the database for `strata migrate`. */
  driver?: () => Driver | Promise<Driver>
  /** The table that records applied migrations (default `strata_migrations`). */
  migrationsTable?: string
  /** `strata generate go`: Go code for the opngw Go SDK's Strata runtime. */
  go?: GoConfig
}

/** Where `strata generate go` writes and how it names things. */
export interface GoConfig {
  /** Output folder, relative to the config file (default `./db`); `--out` overrides it. */
  out?: string
  /** Go package name (default: the output folder's name); `--package` overrides it. */
  package?: string
  /** Go names of row types by SQL table name, where the derived singular is wrong. */
  names?: Record<string, string>
}

/** Typed helper for `strata.config.ts`. */
export function defineConfig(config: StrataConfig): StrataConfig {
  return config
}

export interface LoadedConfig {
  config: StrataConfig
  schema: Record<string, unknown>
  /** Absolute path of the migrations folder. */
  out: string
  /** Absolute path of the folder of the config file. */
  dir: string
}

export const CONFIG_FILES = [
  "strata.config.ts",
  "strata.config.mts",
  "strata.config.js",
  "strata.config.mjs",
]

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * Loads the config file (`path`, or the first of {@link CONFIG_FILES} in `cwd`). TypeScript files
 * load through Node's type stripping (Node 22.18+ or 23.6+).
 */
export async function loadConfig(path?: string, cwd = process.cwd()): Promise<LoadedConfig> {
  let file = path ? resolve(cwd, path) : undefined
  if (!file) {
    for (const name of CONFIG_FILES) {
      if (await exists(resolve(cwd, name))) {
        file = resolve(cwd, name)
        break
      }
    }
  }
  if (!file || !(await exists(file)))
    throw new StrataError(`no config file (${path ?? CONFIG_FILES.join(", ")}) in ${cwd}`)
  const mod = (await import(pathToFileURL(file).href)) as { default?: StrataConfig }
  const config = mod.default
  if (!config || typeof config !== "object" || !config.dialect || !config.schema)
    throw new StrataError(`${file}: export default defineConfig({ dialect, schema, ... })`)
  const base = dirname(file)
  const schema =
    typeof config.schema === "string"
      ? ((await import(
          pathToFileURL(isAbsolute(config.schema) ? config.schema : resolve(base, config.schema))
            .href
        )) as Record<string, unknown>)
      : config.schema
  return { config, schema, out: resolve(base, config.out ?? "migrations"), dir: base }
}
