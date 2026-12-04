import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { main } from "../src/cli.js"
import { blob, integer, json, pgTable, table, text } from "../src/index.js"
import {
  diffSnapshots,
  generateGo,
  goName,
  renderMigration,
  singular,
  snapshotSchema,
} from "../src/migrate/index.js"
import { isTable, tableMeta } from "../src/table.js"
import * as schema from "./fixtures/go/schema.js"

// Golden files: UPDATE_GOLDEN=1 pnpm test rewrites them. opngw-sdk keeps copies of them
// (integration/testschema): STRATA_GO_SDK_PATH=../opngw-sdk checks that they are equal and
// that the generated package builds against the SDK's runtime.
const golden = join(dirname(fileURLToPath(import.meta.url)), "golden", "go")
const update = process.env.UPDATE_GOLDEN === "1"
const sdk = process.env.STRATA_GO_SDK_PATH

async function expectGolden(name: string, actual: string): Promise<void> {
  const file = join(golden, name)
  if (update) await writeFile(file, actual)
  expect(actual).toBe(await readFile(file, "utf8"))
}

function hasGo(): boolean {
  try {
    execFileSync("go", ["version"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

const portable = Object.fromEntries(
  Object.entries(schema).filter(([, v]) => !isTable(v) || !tableMeta(v).dialect),
)

describe("Go code generation", () => {
  const source = generateGo(schema, { package: "testschema" })

  test("matches the golden file", async () => {
    await expectGolden("strata_gen.go", source)
  })

  test("the golden DDL the Go tests create their tables with", async () => {
    await expectGolden(
      "postgres.sql",
      renderMigration(diffSnapshots(undefined, snapshotSchema(schema, "postgres"))),
    )
    await expectGolden(
      "sqlite.sql",
      renderMigration(diffSnapshots(undefined, snapshotSchema(portable, "sqlite"))),
    )
  })

  test("is deterministic: the order of the schema module does not matter", () => {
    const reversed = Object.fromEntries(Object.entries(schema).reverse())
    expect(generateGo(reversed, { package: "testschema" })).toBe(source)
  })

  test("carries the do-not-edit header Go tools recognize", () => {
    expect(source.split("\n")[0]).toMatch(/^\/\/ Code generated .* DO NOT EDIT\.$/)
  })

  test.runIf(hasGo())("is formatted as gofmt formats it", () => {
    const out = execFileSync("gofmt", ["-l", join(golden, "strata_gen.go")], { encoding: "utf8" })
    expect(out).toBe("")
  })

  test.runIf(!!sdk)("equals the copy in opngw-sdk", async () => {
    const dir = join(sdk!, "integration", "testschema")
    expect(await readFile(join(dir, "strata_gen.go"), "utf8")).toBe(source)
    for (const name of ["postgres.sql", "sqlite.sql"])
      expect(await readFile(join(dir, "testdata", name), "utf8")).toBe(
        await readFile(join(golden, name), "utf8"),
      )
  })

  test.runIf(!!sdk && hasGo())(
    "builds against the SDK's runtime",
    () => {
      execFileSync("go", ["vet", "./testschema/"], {
        cwd: join(sdk!, "integration"),
        stdio: "pipe",
      })
    },
    120_000,
  )

  test("checks the schema for the config's dialect", () => {
    expect(() => generateGo(schema, { package: "db", dialect: "sqlite" })).toThrow(
      /declared for postgres/,
    )
    expect(generateGo(portable, { package: "db", dialect: "sqlite" })).toContain("package db\n")
  })
})

describe("Go names", () => {
  test("Pascal case with Go's initialisms", () => {
    expect(goName("created_at")).toBe("CreatedAt")
    expect(goName("customerId")).toBe("CustomerID")
    expect(goName("apiURL")).toBe("APIURL")
    expect(goName("HTTPServer")).toBe("HTTPServer")
    expect(goName("enterprise-plus")).toBe("EnterprisePlus")
    expect(goName("2fa")).toBe("X2fa")
    expect(goName("")).toBe("X")
  })

  test("singulars of row types", () => {
    for (const [plural, one] of [
      ["customers", "customer"],
      ["categories", "category"],
      ["addresses", "address"],
      ["boxes", "box"],
      ["statuses", "status"],
      ["status", "status"],
      ["courses", "course"],
      ["data", "data"],
    ])
      expect(singular(plural!)).toBe(one)
    const data = table("data", { id: integer().primaryKey() })
    expect(generateGo({ data }, { package: "db" })).toContain("type DataRow struct")
    expect(generateGo({ data }, { package: "db", names: { data: "Datum" } })).toContain(
      "type Datum struct",
    )
  })

  test("refuses what Go cannot express", () => {
    expect(() => generateGo({}, { package: "db" })).toThrow(/no tables/)
    expect(() => generateGo(schema, { package: "Db" })).toThrow(/not a Go package name/)
    expect(() => generateGo(schema, { package: "func" })).toThrow(/not a Go package name/)
    const pair = {
      a: table("user", { id: integer().primaryKey() }),
      b: table("users", { id: integer().primaryKey() }),
    }
    expect(() => generateGo(pair, { package: "db" })).toThrow(/Go name User .* go\.names/)
    const twice = table("t", { userId: integer(), userID: integer() })
    expect(() => generateGo({ twice }, { package: "db" })).toThrow(/two columns are named UserID/)
    const blobs = pgTable("b", { id: integer().primaryKey(), data: blob().array() })
    expect(() => generateGo({ blobs }, { package: "db" })).toThrow(/blob arrays/)
    const wt = table("with_tenant", { id: integer().primaryKey(), name: text() })
    expect(() => generateGo({ wt }, { package: "db" })).toThrow(/method of Queries/)
    const batches = table("batches", { id: integer().primaryKey() })
    expect(() => generateGo({ batches }, { package: "db" })).toThrow(/Batch .* go\.names/)
    const bad = table("bad", { data: json().goType("Thing", "example.com/model") })
    expect(() => generateGo({ bad }, { package: "db" })).toThrow(/names no package/)
  })
})

describe("Go types of JSON columns and portable defaults", () => {
  test("imports the type's package, under its name when the path says otherwise", () => {
    const things = table("things", {
      id: text().primaryKey().defaultGenerator("uuidv7"),
      a: json().notNull().goType("model.A", "example.com/app/model"),
      b: json().goType("[]v2.B", "example.com/lib/v2"),
      c: json().goType("map[string]other.C", "example.com/go-thing"),
      d: json().goType("map[string]any"),
      raw: json(),
    })
    const go = generateGo({ things }, { package: "db" })
    expect(go).toContain(
      'import (\n\t"context"\n\t"encoding/json"\n\n\t"example.com/app/model"\n\tother "example.com/go-thing"\n\tv2 "example.com/lib/v2"\n\t"github.com/benouarets-dev/opngw-sdk/strata"\n)',
    )
    // NULL is a nil pointer; JSON's null is the zero value of the type.
    expect(go).toMatch(/\tA +model\.A +`json:"a"`/)
    expect(go).toMatch(/\tB +\*\[\]v2\.B +`json:"b"`/)
    expect(go).toMatch(/\tRaw +json\.RawMessage +`json:"raw"`/)
    // A portable generator makes the field optional; $defaultFn alone does not.
    expect(go).toMatch(/\tID +strata\.Opt\[string\]/)
    expect(go).toContain("Generate: strata.GenerateUUIDv7")
  })
})

describe("strata generate go", () => {
  let dir: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "strata-go-"))
  })
  afterAll(() => rm(dir, { recursive: true, force: true }))

  test("writes the file, and --check tells whether it is up to date", async () => {
    const lines: string[] = []
    const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), cwd: dir }
    process.env.STRATA_TEST_OUT = join(dir, "migrations")
    process.env.STRATA_TEST_DB = join(dir, "app.db")
    process.env.STRATA_TEST_VERSION = "1"
    const config = [
      "--config",
      join(fileURLToPath(import.meta.url), "../fixtures/cli/strata.config.ts"),
    ]
    expect(await main(["generate", "go", "--out", "gen/models", ...config], io)).toBe(0)
    const file = join(dir, "gen", "models", "strata_gen.go")
    const text = await readFile(file, "utf8")
    expect(text).toContain("package models\n")
    expect(lines.at(-1)).toBe("wrote gen/models/strata_gen.go (package models)")
    const check = ["generate", "go", "--out", "gen/models", "--check", ...config]
    expect(await main(check, io)).toBe(0)
    await writeFile(file, text + "// edited\n")
    expect(await main(check, io)).toBe(1)
    expect(lines.at(-1)).toMatch(/not up to date/)
    expect(
      await main(["generate", "go", "--out", "gen/models", "--package", "db", ...config], io),
    ).toBe(0)
    expect(await readFile(file, "utf8")).toContain("package db\n")
    expect(await main(["generate", "rust", ...config], io)).toBe(2)
  })
})
