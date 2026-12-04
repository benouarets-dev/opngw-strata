import { mkdir, readFile, writeFile } from "node:fs/promises"
import { basename, join, relative, resolve } from "node:path"
import { parseArgs } from "node:util"
import { generateGo, GO_FILE } from "./codegen/go.js"
import { VERSION } from "./index.js"
import { generateMigration, pendingChanges } from "./migrate/generate.js"
import { loadConfig } from "./migrate/config.js"
import { readMigrations } from "./migrate/files.js"
import { migrate } from "./migrate/migrator.js"

const USAGE = `strata ${VERSION}

Usage:
  strata generate [--name <name>]       write the next migration from the schema changes
  strata migrate [--allow-destructive]  apply pending migrations to the database
  strata check                          fail when the schema has changes without a migration
  strata generate go [--out <dir>] [--package <name>] [--check]
                                        write <dir>/${GO_FILE}: Go code for the schema
                                        (--check: fail when the file is not up to date)

Options:
  --config <path>   config file (default: strata.config.{ts,mts,js,mjs} in the current folder)
  -h, --help        this help
`

export interface CliIO {
  out: (line: string) => void
  err: (line: string) => void
  cwd?: string
}

/** Runs the CLI; returns the exit code. */
export async function main(
  argv: string[],
  io: CliIO = { out: console.log, err: console.error },
): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        config: { type: "string" },
        name: { type: "string" },
        out: { type: "string" },
        package: { type: "string" },
        check: { type: "boolean" },
        "allow-destructive": { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    })
  } catch (err) {
    io.err((err as Error).message)
    io.err(USAGE)
    return 2
  }
  const { values, positionals } = parsed
  const command = positionals[0]
  if (values.version) {
    io.out(VERSION)
    return 0
  }
  if (values.help || !command) {
    io.out(USAGE)
    return command || values.help ? 0 : 2
  }
  try {
    const { config, schema, out, dir } = await loadConfig(values.config, io.cwd)
    if (command === "generate" && positionals[1] === "go") {
      const folder = values.out
        ? resolve(io.cwd ?? process.cwd(), values.out)
        : resolve(dir, config.go?.out ?? "db")
      const pkg =
        values.package ?? config.go?.package ?? basename(folder).toLowerCase().replace(/\W/g, "_")
      const source = generateGo(schema, {
        package: pkg,
        dialect: config.dialect,
        ...(config.go?.names ? { names: config.go.names } : {}),
      })
      const file = join(folder, GO_FILE)
      const shown = relative(io.cwd ?? process.cwd(), file) || file
      if (values.check) {
        const current = await readFile(file, "utf8").catch(() => undefined)
        if (current === source) {
          io.out(`${shown} is up to date`)
          return 0
        }
        io.err(`${shown} is not up to date with the schema: strata generate go`)
        return 1
      }
      await mkdir(folder, { recursive: true })
      await writeFile(file, source)
      io.out(`wrote ${shown} (package ${pkg})`)
      return 0
    }
    if (positionals.length > 1) {
      io.err(`unexpected ${positionals.slice(1).join(" ")}`)
      io.err(USAGE)
      return 2
    }
    switch (command) {
      case "generate": {
        const result = await generateMigration({
          schema,
          dialect: config.dialect,
          out,
          ...(values.name ? { name: values.name } : {}),
        })
        if (!result.file) {
          io.out("no schema changes")
          return 0
        }
        io.out(`wrote ${result.file} (${result.plan.statements.length} statements)`)
        for (const reason of result.plan.destructive) io.err(`destructive: ${reason}`)
        if (result.plan.destructive.length)
          io.err(
            "review the file; renames show up as drop + add. migrate needs --allow-destructive",
          )
        return 0
      }
      case "check": {
        const plan = await pendingChanges({ schema, dialect: config.dialect, out })
        if (!plan.statements.length) {
          io.out("migrations are up to date with the schema")
          return 0
        }
        io.err(
          `the schema has ${plan.statements.length} changes without a migration: strata generate`,
        )
        return 1
      }
      case "migrate": {
        if (!config.driver) throw new Error("the config has no driver: driver: () => ...")
        const driver = await config.driver()
        const result = await migrate(driver, await readMigrations(out), {
          allowDestructive: values["allow-destructive"] ?? false,
          ...(config.migrationsTable ? { table: config.migrationsTable } : {}),
          onMigration: (m) => io.out(`applying ${m.id}`),
        })
        io.out(
          result.applied.length
            ? `applied ${result.applied.length} migrations`
            : "the database is up to date",
        )
        const closable = driver as { close?: () => unknown; end?: () => unknown }
        await closable.close?.()
        return 0
      }
      default:
        io.err(`unknown command ${command}`)
        io.err(USAGE)
        return 2
    }
  } catch (err) {
    io.err(err instanceof Error ? err.message : String(err))
    return 1
  }
}
